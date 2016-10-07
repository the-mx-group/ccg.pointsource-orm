var _ = require('lodash'),
    extend = require('util')._extend,
    JSONPath = require('jsonpath-plus'),
    FIELD_TYPES = require('./ormConstants').FIELD_TYPES,
    VALUE_CONVERTERS = require('./valueConverters'),
    RELATIONSHIPS = require('./ormConstants').RELATIONSHIPS,
    generator = require('./generator'),
    uuid = require('node-uuid'),
    async = require('async'),
    shortid = require('shortid'),
    Q = require('q');




var Instance = function (values) {
    this.values = [];

    this._isNull = function(value)
    {
        if (!value)
        {
            return true;
        }
        return this.Model.orm.options.spaceIsNull && value === ' ' || false;
    }

    /**
     * Creates a reference record
     * @param field
     * @param options
     * @param next
     */
    this.createRecord = function (field, options, next) {
        var self = this;
        var modelName = null;
        var fieldValue = field.value;
        if (Array.isArray(fieldValue) === false) {
            fieldValue = [fieldValue];
        }
        var target = field.relationship.target;
        var createdRecords = [];
        async.each(fieldValue, function (value, cb) {
            if (typeof target === 'object') {
                // Polymorphism
                // Use the field value as the discriminator
                if (typeof target.oneOf === 'object') {
                    var discriminator = target.discriminator || field.fieldPath;
                    modelName = target.oneOf[value[discriminator]];
                }
            } else if (typeof target === 'function') {
                modelName = target(value);
            } else {
                modelName = target;
            }
            if (!modelName) {
                return cb('Model name cannot be null for field: ' + field.fieldPath);
            }
            var targetModel = self.Model.getModel(modelName);
            if (!targetModel) {
                return cb('Could not find target model: ' + modelName);
            }
            targetModel.create(value, options, function (err, record) {
                if (err) {
                    return cb(err);
                }
                createdRecords.push(record);
                cb(null, record);
            });
        }, function (err) {
            next(err, createdRecords);
        });
    }
};

Instance.prototype._setFromRaw = function (values, attributes, instanceValues, next) {
    var subDocument = false;
    if (next === undefined) {
        next = attributes;
        attributes = null;
        instanceValues = null;
    }

    if (!attributes) {
        attributes = this.Model.attributes;
    }
    if (!instanceValues) {
        instanceValues = this.values;
    }
    var self = this;
    async.forEach(attributes, function (attribute, callback) {
        var cloned = extend({}, attribute);
        var type = attribute.type;
        if (Array.isArray(attribute.attributes)) {
            var iValues = [];
            // Populate the subdocument of attributes:
            self._setFromRaw(values, attribute.attributes, iValues, function (err) {
                if (iValues.length > 0) {
                    cloned.value = iValues;
                    instanceValues.push(cloned);
                }
                callback();
            });
        } else {
            if (!attribute.column) {
                return callback()
            }

            var result = JSONPath({json: values, path: attribute.column});
            var value = result.length === 1 ? result[0] : null;
            if (self._isNull(value)) {
                return callback();
            }
            Q.fcall(function () {
                if (typeof cloned.value === 'function') {
                    value = cloned.value(value);
                }
                var converter = cloned.converter;
                if (!converter) {
                    converter = VALUE_CONVERTERS.get(type);
                }
                if (converter && typeof converter.fromRaw === 'function') {
                    value = converter.fromRaw(value);
                }
                return value;
            }).then(function (value) {
                cloned.value = value;
                instanceValues.push(cloned);
                callback();
            }, next);
        }

    }, next);

};

Instance.prototype._setFromDocument = function (values, next) {
    var self = this;
    async.forEach(this.Model.attributes, function (attribute, callback) {
        var cloned = extend({}, attribute);
        if (cloned.ignoreOnDoc) {
            return callback();
        }
        var result = JSONPath({json: values, path: attribute.objectPath || attribute.fieldPath});
        Q.fcall(function () {
            var value = result && result.length === 1 ? result[0] : null;
            if (attribute.relationship && attribute.relationship.inherits) {
                // If this is an extends, then the value needs to be the values object;
                value = values;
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
                value = attribute.value(value || values);
            } else {
                var converter = attribute.converter;
                if (!converter) {
                    converter = VALUE_CONVERTERS.get(type);
                }
                if (converter && typeof converter.toRaw === 'function') {
                    return Q.when(converter.toRaw(value || values));
                }
            }
            return value;
        }).then(function (value) {
            if (value !== null && value !== undefined) {
                cloned.value = value;
                self.values.push(cloned);
            }
            callback();
        }, callback)


    }, next);
};

Instance.prototype.set = function (values, options, next) {
    if (next === undefined) {
        next = options;
        options = null;
    }
    options = options || {};
    // Build an instance from the column mappings
    if (options.raw) {
        this._setFromRaw(values, next);
    } else {
        // This is a json document, build up the attributes from json objects
        this._setFromDocument(values, next);
    }

};

Instance.prototype.getValue = function (key) {
    var attribute = this.values.find(function (item) {
        return item.fieldPath === key;
    });
    return attribute && attribute.value || null;
};

Instance.prototype.setValue = function (key, value) {
    if (value !== null &&
        value !== undefined &&
        (!Array.isArray(value) || value.length > 0)) {
        var attribute = this.Model.getAttribute(key);
        if (attribute) {
            var cloned = _.extend({}, attribute);
            cloned.value = value;
            this.values.push(cloned);
        }
    }
};


function setValueByPath(receiver, key, value) {
    var result = object = {};
    var arr = key.split('.');
    for (var i = 0; i < arr.length - 1; i++) {
        object = object[arr[i]] = {};
    }
    object[arr[arr.length - 1]] = value;
    if (arr.length > 1) {
        _.merge(receiver, result);
    } else {
        _.extend(receiver, result);
    }
}

/**
 * Builds a json object from the set values
 */
Instance.prototype.toJson = function () {
    var json = {};
    this.values.forEach(function (item) {

        if (!item.ignore && (item.value !== null || !item.ignoreIfNull)) {
            if (item.type === FIELD_TYPES.SUB_DOCUMENT) {
                var subJson = json[item.fieldPath] = {};
                item.value.forEach(function (subItem) {
                    setValueByPath(subJson, subItem.objectPath || subItem.fieldPath, subItem.value)
                });
            } else {
                setValueByPath(json, item.objectPath || item.fieldPath, item.value);
            }
        }
    });
    return json;
};

/**
 * Binds source values to target values.  If a relationship is specified, the
 * foriegn key attribute is inspected to determine which way the values are injected
 * @param source
 * @param target
 * @param field
 */

Instance.prototype.bindForeignKeyValues = function (field) {

    var foreignKey = field.relationship.foreignKey;
    if (Array.isArray(foreignKey) === false) {
        foreignKey = [foreignKey];
    }
    var self = this;
    _.forEach(foreignKey, function (fk) {
        var sourceKey = null;
        var targetKey = null;
        if (typeof foreignKey === 'object') {
            // Designated source/target
            sourceKey = fk.source;
            targetKey = fk.target;
        }
        var sourceValue = self.getValue(sourceKey);
        var fieldValue = field.value;
        if (Array.isArray(fieldValue) === false) {
            fieldValue = [fieldValue];
        }
        fieldValue.forEach(function (item) {
            item[targetKey] = sourceValue;
        });
    });
};

Instance.prototype._save = function (options, next) {
    var record = {};
    var belongToRefs = [];
    var hasRefs = [];
    var self = this;
    // Sets up a json object that contains the column mappings to values
    _.forEach(this.values, function (field) {
        var value = field.value;
        var column = field.column;
        if (field.relationship) {
            var relType = field.relationship.type;
            if (relType === RELATIONSHIPS.BELONGS_TO) {
                if (typeof value === 'object') {
                    // This needs to be created first, then get the
                    belongToRefs.push(field);
                } else {
                    // If the value is not an object then it is assumed
                    // that the value has been injected
                    record[column] = value;
                }

            } else {
                hasRefs.push(field);
            }
        }
        if (column && value !== null) {
            record[column] = value;
        }
    });
    async.eachSeries(belongToRefs, function (field, cb) {
        self.createRecord(field, options, function (err, foreignRecords) {
            if (err) {
                return cb(err);
            }
            // Inject the foreign key here..
            // Take the foreign key from the target, and insert it into the source
            if (foreignRecords.length === 1) {
                var foreignKey = field.relationship.foreignKey;
                var keyValue = foreignRecords[0].getValue(foreignKey);

                record[field.column] = keyValue;
            } else {
                return cb('There was an unexpected number of foreign records created.  BELONGS_TO_MANY not supported');
            }
            cb();

        });
    }, function (err, result) {
        if (err) {
            return next(err);
        }
        options.connection.insert(self.Model.getTableName(), [record], function (err, results) {
            if (err) {
                return next(err);
            }
            // Insert the record
            async.eachSeries(hasRefs, function (field, cb) {
                // Inject foreign key values into the foreign records
                self.bindForeignKeyValues(field);
                self.createRecord(field, options, cb);
            }, function (err, results) {
                next(err, self);
            });
        });

    });
};

Instance.prototype.save = function (options, next) {
    var self = this;
    if (next === undefined) {
        next = options;
        options = {};
    }

    options.include = options.include || {};

    if (options.connection === undefined) {
        // wrap the next so we can make a transaction
        self.Model.orm.runWithConnection(function (connection, done) {
            options.connection = connection;
            self._save.call(self, options, done);
        }, next);

    } else {
        self._save.call(self, options, next);
    }


};

module.exports = Instance;