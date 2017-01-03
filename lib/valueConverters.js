var FIELD_TYPES = require('./ormConstants').FIELD_TYPES,
    _ = require('lodash'),
    async = require('async'),
    Q = require('q');

var boolean = {
    toRaw : function(value){
        if (value === true)
        {
            return 'Y';
        }
        return 'N';

    },
    fromRaw : function(value){
        if (value === 'Y'){
            return true;
        }
        return false;
    }
};

var mappedArray = {
    toRaw : function(value, doc, field, attributeToValueResolver){
        var deferred = Q.defer();
        if (field.reverse)
        {
            _.reverse(value);
        }
        var resolvedValues = [];
        async.forEachOf(value, function(item, index, cb){
            var def = field.elements[index];
            if (!def)
            {
                return cb();
            }
            attributeToValueResolver(item, def, function(err, values){
                if (err){
                    return cb(err);
                }
                if (values)
                {
                    resolvedValues = resolvedValues.concat(values);
                }
                cb();
            });
        }, function(err){
            if (err){
                return deferred.reject(err);
            }
            deferred.resolve(resolvedValues);
        });
        return deferred.promise;
    },
    fromRaw : function(value, rawValues, field, attributeToValueResolver){
        var deferred = Q.defer();
        var array = [];
        async.forEachOf(field.elements, function(item, index, cb){
            attributeToValueResolver(rawValues, item, function(err, values){
                if (err){
                    return cb(err);
                }
                if (_.keys(values).length > 0) {
                    array.push(values);
                }
                cb();
            });
        }, function(err){
            if (err){
                return deferred.reject(err);
            }
            if (field.reverse)
            {
                _.reverse(array);
            }
            deferred.resolve(array);
        });
        return deferred.promise;
    }
};
var CONVERTER_MAP = {};
CONVERTER_MAP[FIELD_TYPES.BOOLEAN] = boolean;
CONVERTER_MAP[FIELD_TYPES.MAPPED_ARRAY_ELEMENTS] = mappedArray;

function get(type){
    return CONVERTER_MAP[type];
}

module.exports = {
    get : get
};