var _ = require('lodash'),
    async = require('async'),
    Q = require('q'),
    FIELD_TYPES = require('./ormConstants').FIELD_TYPES,
    VALUE_CONVERTERS = require('./valueConverters'),
    util = require('util'),
    generator = require('./generator'),
    uuid = require('node-uuid'),
    shortid = require('shortid'),
    JSONPath = require('jsonpath-plus');

function ValueBuilder() {
    var self = this;
    this._values = null;
    this._model = null;
    this.visitorStack = [];
    this.isNull = function(value){
        if (!value) {
            return true;
        }
        return this._model.orm.options.spaceIsNull && value === ' ' || false;
    }

    this.build = function (values, model, next) {
        var cloned = _.cloneDeep(model.attributes);
        this._values = values;
        this._model = model;
        this.pathStack = [];
        async.forEachOfSeries(cloned, function (a, index, callback) {
            Q.when(a.accept(self), function (keepGoing) {
                callback(_.isNil(keepGoing) || keepGoing ? null : 'Stop');
            }, function (err) {
                callback(err);
            });
        }, function (err) {
            next(err !== 'Stop' ? err : null, cloned);
        });
    }
}

ValueBuilder.prototype.begin = function(attribute){
    var fieldPath = attribute.fieldPath;
    this.pathStack.push(fieldPath);
}

ValueBuilder.prototype.end = function(attribute){
    this.pathStack.pop();
    if (this.visitorStack.length > 0)
    {
        var v = this.visitorStack.pop();
        if (_.isFunction(v.end))
        {
            v.end(attribute);
        }
    }
}


ValueBuilder.prototype.visit = function(attribute){

}

function RawValueBuilder(){
    ValueBuilder.call(this);
}


function getRawVisitor(attribute){
    if (attribute.type === FIELD_TYPES.ARRAY)
    {
        return new RawArrayValueVisitor();
    }
    return new RawValueVisitor();
}


RawValueBuilder.prototype.visit = function(attribute){
    var visitor = getRawVisitor(attribute);
    this.visitorStack.push(visitor);
    return visitor.visit(attribute, this._values, this._model, this.isNull.bind(this));
}

util.inherits(RawValueBuilder, ValueBuilder);

function RawValueVisitor(){}

RawValueVisitor.prototype.visit = function(attribute, documentValues, model, nullComparator){
    var type = attribute.type;
    if (type === FIELD_TYPES.OBJECT || type === FIELD_TYPES.ARRAY) {
        return true;
    }
    var deferred = Q.defer();
    var value = null;
    if (attribute.column) {
        value = documentValues[attribute.column];
    }

    Q.fcall(function () {
        if (typeof attribute.value === 'function') {
            value = attribute.value(value);
        } else if (_.isArray(attribute.value)) {
            var self = this;
            var concatenated = [];
            var deferred = Q.defer();
            async.forEachOfSeries(attribute.value, function(path, index, callback){
                    model.getAttributeByPath(path, function(err, found){
                        if (err){
                            return callback(err);
                        }
                        if (!found){
                            return callback(util.format('Attribute with path: %s, is not found', path));
                        }
                        var foundValue = documentValues[found.column];
                        if (!foundValue)
                        {
                            return callback(util.format('The primary key: %s, for model: %s, cannot contain a null value.  Please check the table definition',
                                path, model.getModelName()));
                        }
                        concatenated.push(foundValue);
                        callback();
                    });
            }, function(err){
                if (err){
                    return deferred.reject(err);
                }
                deferred.resolve(concatenated.join('_'));
            });
            return deferred.promise;
        }
        var converter = attribute.converter || VALUE_CONVERTERS.get(type);
        if (converter && typeof converter.fromRaw === 'function') {
            value = converter.fromRaw(value, documentValues, attribute);
        }
        if (nullComparator(value)) {
            return null;
        }
        return value;

    }).then(function (value) {
        attribute.value = value;
        deferred.resolve();
    }, function (err) {
        deferred.reject(err);
    });

    return deferred.promise;
}

function RawArrayValueVisitor(){
    RawValueVisitor.call(this);
}



RawArrayValueVisitor.prototype.end = function(attribute){
}

util.inherits(RawArrayValueVisitor, RawValueVisitor);

function DocumentValueBuilder(){
    ValueBuilder.call(this);
}


function DocumentValueVisitor(){

}

DocumentValueVisitor.prototype.visit = function(attribute, documentValues, fullPathStack){
    var self = this;
    var type = attribute.type;
    if (type === FIELD_TYPES.OBJECT ||
        type === FIELD_TYPES.ARRAY ||
        attribute.ignoreOnDoc ||
        !attribute.column) {
        return true;
    }
    var path = fullPathStack.join('.');

    // This is a small oddity.  If there is an indexed element sought with a array.[1].someField
    // it must appear without the '.' character.  So it must look like array[1].someField
    // the following string replace corrects this
    path = path.replace(/\.\[/g, '[');

    var result = JSONPath({json: documentValues, path: path});
    var value = result && result.length === 1 ? result[0] : null;

    var deferred = Q.defer();
    Q.fcall(function () {
        if (attribute.relationship && attribute.relationship.inherits) {
            // If this is an extends, then the value needs to be the values object;
            value = documentValues;
        }
        var type = attribute.type;
        // Generate any value
        if (!value && type === FIELD_TYPES.UUID) {
            value = generator.uuid();
        } else if (!value && type === FIELD_TYPES.SHORT_ID) {
            value = generator.shortId();
        } else if (!value && type === FIELD_TYPES.UNIQUE_NUMBER) {
            value = generator.uniqueNumber();
            if (attribute.prefix) {
                value = attribute.prefix + value;
            }
        } else if (typeof attribute.value === 'function') {
            // If the value for the field is null, then use the complete object
            value = attribute.value(value, self._values);
        } else {
            var converter = attribute.converter || VALUE_CONVERTERS.get(type);
            if (converter && typeof converter.toRaw === 'function') {
                return Q.when(converter.toRaw(value, documentValues, attribute));
            }
        }
        return value;

    }).then(function (value) {
        attribute.value = value;
        deferred.resolve();
    }, function(err){
        deferred.reject(err);
    })
    return deferred.promise;
}

function DocumentArrayValueVisitor(){
    DocumentValueVisitor.call(this);
}

DocumentArrayValueVisitor.prototype.end = function(attribute)
{
}


util.inherits(DocumentArrayValueVisitor, DocumentValueVisitor);

function getValueVisitor(attribute){
    if (attribute.type === FIELD_TYPES.ARRAY){
        return new DocumentArrayValueVisitor();
    }else{
        return new DocumentValueVisitor();
    }
}

DocumentValueBuilder.prototype.visit = function(attribute){
    var visitor = getValueVisitor(attribute);
    this.visitorStack.push(visitor);
    return visitor.visit(attribute, this._values, this.pathStack);
}

util.inherits(DocumentValueBuilder, ValueBuilder);


function buildValues(values, options, model, next) {
    var builder = null;
    if (options.raw) {
        builder = new RawValueBuilder();
    } else {
        builder = new DocumentValueBuilder();
    }
    builder.build(values, model, next);
}

module.exports = {
    buildValues: buildValues
}